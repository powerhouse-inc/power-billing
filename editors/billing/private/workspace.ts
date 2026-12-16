/**
 * The private workspace's decisions, independent of React and Connect.
 *
 * `loadPrivateWorkspace` answers, for one signed-in account on this device:
 * which private drives hold its drafts, where a new draft goes, and whether
 * anything about the identity, the local reactor or a sync remote is
 * unexpected. Anything unexpected refuses the workspace instead of guessing.
 * It never writes to the organization drive the app is open on.
 */
import type {
  InvoiceDocument,
  InvoiceState,
} from "@powerhousedao/invoice/document-models/invoice";
import { validateContributorProfile } from "../../../billing/contributorProfile.js";
import type { ContributorProfileValues } from "../../../billing/contributorProfile.js";
import { ContributorProfile } from "./contributor-profile-model.js";
import type {
  ContributorProfileAction,
  ContributorProfileEntry,
  ContributorProfileState,
} from "./contributor-profile-model.js";
import { profileToInvoiceIssuer } from "./profile.js";
import { dropLegacyStorage, migrateLegacyStorage } from "./legacy-storage.js";
import type { LegacyStorage } from "./legacy-storage.js";
import {
  comparableOrigin,
  compareRemoteRegistration,
  organizationOriginsOf,
} from "./personal-endpoint.js";
import type {
  KnownOrganizationHosts,
  RemoteRegistration,
  VerifiedPersonalDrive,
} from "./personal-endpoint.js";
import type {
  PrivateIndexAction,
  PrivateIndexEntry,
} from "./private-index-model.js";
import {
  accountKeyFor,
  deviceDriveSyncProblem,
  documentInAnotherDriveReason,
  NO_LOCAL_REACTOR_REASON,
  PrivateSpaceRefusal,
  retiredDriveSyncingWithOrganizationReason,
} from "./registry.js";
import type {
  AccountKey,
  PersonalDriveRecord,
  PrivateDraftLink,
  RefusalRecovery,
  WorkspaceRecord,
  WorkspaceRegistry,
} from "./registry.js";

/** The local reactor, as the private workspace uses it. */
export interface PrivateStoragePort {
  /** Sync remotes of the local reactor; null when Connect has no local reactor. */
  listRemotes(): readonly RemoteRegistration[] | null;
  driveExists(driveId: string): Promise<boolean>;
  /**
   * The documents (drives) with a relationship to this document. A document
   * syncs through every drive that lists it, not only the one it was made in.
   */
  listParents(documentId: string): Promise<string[]>;
  /** Creates a drive in the local reactor only, with no sync remote. */
  createLocalDrive(name: string): Promise<string>;
  addRemote(input: { driveId: string; graphqlEndpoint: string }): Promise<void>;
  /** Removes the drive's sync remotes with exactly this endpoint, and no other. */
  removeRemote(input: {
    driveId: string;
    graphqlEndpoint: string;
  }): Promise<void>;
  listInvoices(driveId: string): Promise<InvoiceDocument[]>;
  createInvoice(input: {
    driveId: string;
    name: string;
    /** Issuer prefilled from the private profile on a new draft only. */
    issuer?: InvoiceState["issuer"];
    /** Default currency prefilled from the private profile on a new draft only. */
    currency?: string;
  }): Promise<string>;
  /** The Billing Private Index documents in one drive of the local reactor. */
  listPrivateIndexes(driveId: string): Promise<PrivateIndexEntry[]>;
  /** Creates an empty private index in a drive of the local reactor. */
  createPrivateIndex(driveId: string): Promise<string>;
  /**
   * Applies actions to a private index. Rejects with `PrivateIndexRefusedError`
   * when the model refuses one, and with another error when the write fails.
   */
  executePrivateIndex(
    documentId: string,
    actions: readonly PrivateIndexAction[],
  ): Promise<void>;
  /** The Contributor Profile documents in one drive of the local reactor. */
  listProfiles(driveId: string): Promise<ContributorProfileEntry[]>;
  /** Creates an empty contributor profile in a drive of the local reactor. */
  createProfile(driveId: string): Promise<string>;
  /**
   * Applies actions to a contributor profile. Rejects with
   * `ContributorProfileRefusedError` when the model refuses one.
   */
  executeProfile(
    documentId: string,
    actions: readonly ContributorProfileAction[],
  ): Promise<void>;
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
  /** This browser's old storage, moved into the private index once. */
  legacy?: LegacyStorage | null;
}

export type DraftLocation = "device" | "personal";

export interface PrivateDraft {
  document: InvoiceDocument;
  location: DraftLocation;
  /** The private drive holding the draft. */
  driveId: string;
}

export interface PrivateProfile {
  documentId: string;
  driveId: string;
  location: DraftLocation;
  state: ContributorProfileState;
}

export type PrivateWorkspaceView =
  | {
      kind: "refused";
      reason: string;
      /** The signed-in account, when the identity checks passed; null otherwise. */
      account: AccountKey | null;
      /** What can end the refusal; Settings offers only these actions. */
      recovery: RefusalRecovery;
    }
  | {
      kind: "ready";
      account: AccountKey;
      record: WorkspaceRecord;
      drafts: PrivateDraft[];
      /** The profile used to prefill new drafts, or null before any profile exists. */
      profile: PrivateProfile | null;
      /** Every profile document in the private drives, so edits reload the space. */
      profileDocumentIds: string[];
      /** Every private drive drafts are listed from: device-only drives, then the personal drive. */
      privateDriveIds: string[];
      /** Device-only drives Reset retired: watched for a sync with the organization's host. */
      retiredDriveIds: string[];
      /** This device's index documents. */
      indexDocumentIds: string[];
      /** Links from this account's drafts to submissions on this app drive. */
      links: PrivateDraftLink[];
      create: () => Promise<string>;
    };

export const MIGRATION_FAILED_REASON =
  "Billing could not move this browser's saved private-draft settings and submission links into your device-only drafts drive. Nothing was lost; reload to try again, or reset this device's private space in Settings to drop them from this browser.";

export async function loadPrivateWorkspace(
  input: LoadPrivateWorkspaceInput,
): Promise<PrivateWorkspaceView> {
  const identity = checkIdentity(input);
  if (identity.kind === "refused") {
    return { ...identity, account: null, recovery: "none" };
  }
  const { account } = identity;
  if (input.legacy) {
    try {
      await migrateLegacyStorage({
        storage: input.legacy,
        account,
        address: input.shellAddress.trim().toLowerCase(),
        organizationDriveId: input.organizationDriveId,
        registry: input.registry,
      });
    } catch (error) {
      if (error instanceof PrivateSpaceRefusal) {
        return {
          kind: "refused",
          reason: error.message,
          account,
          recovery: error.recovery,
        };
      }
      const detail = error instanceof Error ? ` (${error.message})` : "";
      return {
        kind: "refused",
        reason: `${MIGRATION_FAILED_REASON}${detail}`,
        account,
        recovery: "reset",
      };
    }
  }
  const loaded = await readRecord(input.registry, account);
  if (loaded.kind === "refused") return { ...loaded, account };
  const { record, links, deviceDriveIds, indexDocumentIds, retiredDriveIds } =
    loaded;
  // The drive Billing is open on is an organization drive unless it is one of
  // this account's private drives: remember it and its hosts on this device
  // before any check, so no personal Switchboard can ever be one of them, with
  // this or any other organization open (M2).
  if (
    !deviceDriveIds.includes(input.organizationDriveId) &&
    !retiredDriveIds.includes(input.organizationDriveId) &&
    record.personal?.driveId !== input.organizationDriveId
  ) {
    input.registry.rememberOrganizationDrive();
  }
  const assessed = assessRecord({
    record,
    deviceDriveIds,
    organizationDriveId: input.organizationDriveId,
    remotes: input.port.listRemotes(),
    known: input.registry.organizationHosts(),
  });
  if (assessed.kind === "refused") return { ...assessed, account };

  const drives = privateDrives(record, deviceDriveIds);
  const listed = await Promise.all(
    drives.map(async ({ driveId, location }) => {
      if (!(await input.port.driveExists(driveId))) {
        return {
          drafts: [] as PrivateDraft[],
          profiles: [] as PrivateProfile[],
        };
      }
      const [invoices, profiles] = await Promise.all([
        input.port.listInvoices(driveId),
        input.port.listProfiles(driveId),
      ]);
      return {
        drafts: invoices.map((document): PrivateDraft => ({
          document,
          location,
          driveId,
        })),
        profiles: profiles.map((entry): PrivateProfile => ({
          documentId: entry.documentId,
          driveId,
          location,
          state: entry.state,
        })),
      };
    }),
  );
  const drafts = listed.flatMap((item) => item.drafts);
  const profiles = listed.flatMap((item) => item.profiles);
  const profile = selectProfile(profiles);
  const elsewhere = await privateDocumentsInOtherDrives(
    input.port,
    drafts,
    profiles,
  );
  if (elsewhere) return { ...elsewhere, account };

  return {
    kind: "ready",
    account,
    record,
    drafts,
    profile,
    profileDocumentIds: profiles.map((entry) => entry.documentId),
    privateDriveIds: drives.map((drive) => drive.driveId),
    retiredDriveIds,
    indexDocumentIds,
    links: links.filter(
      (link) => link.organizationDriveId === input.organizationDriveId,
    ),
    create: () => createPrivateDraft({ ...input, account }),
  };
}

const EMPTY_RECORD: WorkspaceRecord = {
  version: 1,
  localDriveId: null,
  personal: null,
  destination: "device",
};

interface Refused {
  kind: "refused";
  reason: string;
  recovery: RefusalRecovery;
}

interface LoadedRecord {
  kind: "ok";
  record: WorkspaceRecord;
  links: PrivateDraftLink[];
  deviceDriveIds: string[];
  indexDocumentIds: string[];
  retiredDriveIds: string[];
}

async function readRecord(
  registry: WorkspaceRegistry,
  account: AccountKey,
): Promise<Refused | LoadedRecord> {
  const read = await registry.read(account);
  switch (read.kind) {
    case "empty":
      return {
        kind: "ok",
        record: EMPTY_RECORD,
        links: [],
        deviceDriveIds: [],
        indexDocumentIds: [],
        retiredDriveIds: read.retiredDriveIds,
      };
    case "ok": {
      const personal = read.record.personal;
      if (personal && registry.isDeviceDrive(personal.driveId)) {
        return {
          kind: "refused",
          reason:
            "A device-only drafts drive cannot be a personal drive. Disconnect it in Settings.",
          recovery: "settings",
        };
      }
      return read;
    }
    case "refused":
      return read;
    default: {
      const exhaustive: never = read;
      return exhaustive;
    }
  }
}

/**
 * Checks the stored settings against the organization drive and the local
 * reactor's actual sync remotes, every time they are used. Billing never
 * repairs a surprise silently.
 */
function assessRecord({
  record,
  deviceDriveIds,
  organizationDriveId,
  remotes,
  known,
}: {
  record: WorkspaceRecord;
  deviceDriveIds: readonly string[];
  organizationDriveId: string;
  remotes: readonly RemoteRegistration[] | null;
  known: KnownOrganizationHosts;
}): Refused | { kind: "ok"; personalSync: PersonalSync } {
  if (remotes === null) {
    return {
      kind: "refused",
      reason: NO_LOCAL_REACTOR_REASON,
      recovery: "none",
    };
  }
  if (deviceDriveIds.includes(organizationDriveId)) {
    return {
      kind: "refused",
      reason: PRIVATE_DRIVE_OPEN_REASON,
      recovery: "none",
    };
  }
  if (
    record.personal &&
    (record.personal.driveId === organizationDriveId ||
      known.driveIds.includes(record.personal.driveId))
  ) {
    return {
      kind: "refused",
      reason: PRIVATE_DRIVE_OPEN_REASON,
      recovery: "settings",
    };
  }
  const organizationOrigins = organizationOriginsOf({
    remotes,
    organizationDriveId,
    known,
  });
  const syncing = deviceDriveSyncProblem({
    driveIds: deviceDriveIds,
    remotes,
    organizationOrigins,
  });
  if (syncing) return { kind: "refused", ...syncing };
  if (!record.personal) return { kind: "ok", personalSync: "none" };
  const problem = personalDriveProblem({
    personal: record.personal,
    deviceDriveIds,
    organizationOrigins,
  });
  if (problem) {
    return { kind: "refused", reason: problem, recovery: "settings" };
  }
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
        reason: personalMismatchReason(
          record.personal,
          registration.registeredUrl,
        ),
        recovery: "settings",
      };
    default: {
      const exhaustive: never = registration;
      return exhaustive;
    }
  }
}

const PRIVATE_DRIVE_OPEN_REASON =
  "This is one of your private drives. Open your organization's billing drive to use Billing.";

function personalMismatchReason(
  personal: PersonalDriveRecord,
  registeredUrl: string | null,
): string {
  return `Your personal drive is syncing with ${registeredUrl ?? "an unknown host"} instead of ${personal.origin}. Billing stopped; disconnect it in Settings and connect again.`;
}

/**
 * Why the stored personal drive may not receive private drafts, or null.
 * Checked on every use, not only when it was connected: its sync endpoint is
 * one https host, the one the contributor confirmed, and it serves none of the
 * organization drives this device opened Billing from.
 */
function personalDriveProblem({
  personal,
  deviceDriveIds,
  organizationOrigins,
}: {
  personal: PersonalDriveRecord;
  deviceDriveIds: readonly string[];
  organizationOrigins: readonly string[];
}): string | null {
  if (deviceDriveIds.includes(personal.driveId)) {
    return "Your private-draft settings name your device-only drafts drive as your personal drive. Billing stopped; disconnect the personal drive in Settings.";
  }
  const endpoint = httpsOriginOf(personal.graphqlEndpoint);
  if (endpoint === null || endpoint !== comparableOrigin(personal.origin)) {
    return `Your personal Switchboard settings do not sync with ${personal.origin} over https. Billing stopped; disconnect it in Settings and connect again.`;
  }
  if (organizationOrigins.includes(endpoint)) {
    return `Your personal Switchboard settings point at ${endpoint}, which serves your organization's billing drive. Billing stopped to keep your drafts private; disconnect it in Settings.`;
  }
  return null;
}

/**
 * Why a private draft in `driveId` may not be written now, or null. It reads
 * nothing: pass the sync remotes as they are right before the write. A
 * device-only drive must have no sync remote at all; the personal drive may
 * sync only with the endpoint the contributor confirmed, on a host that does
 * not serve the organization.
 */
export function draftWriteProblem({
  driveId,
  location,
  record,
  organizationDriveId,
  remotes,
  known,
}: {
  driveId: string;
  location: DraftLocation;
  record: WorkspaceRecord;
  organizationDriveId: string;
  remotes: readonly RemoteRegistration[] | null;
  /** The organization hosts this device remembers, read right before the write. */
  known: KnownOrganizationHosts;
}): string | null {
  if (remotes === null) return NO_LOCAL_REACTOR_REASON;
  if (driveId === organizationDriveId || known.driveIds.includes(driveId))
    return PRIVATE_DRIVE_OPEN_REASON;
  const organizationOrigins = organizationOriginsOf({
    remotes,
    organizationDriveId,
    known,
  });
  if (location === "device") {
    return (
      deviceDriveSyncProblem({
        driveIds: [driveId],
        remotes,
        organizationOrigins,
      })?.reason ?? null
    );
  }
  const personal = record.personal;
  if (personal?.driveId !== driveId) {
    return "This draft's drive is no longer your personal drive. Billing stopped; reopen the draft from the list.";
  }
  const problem = personalDriveProblem({
    personal,
    deviceDriveIds: [],
    organizationOrigins,
  });
  if (problem) return problem;
  const registration = compareRemoteRegistration({
    remotes,
    driveId,
    graphqlEndpoint: personal.graphqlEndpoint,
  });
  return registration.kind === "mismatch"
    ? personalMismatchReason(personal, registration.registeredUrl)
    : null;
}

/**
 * Why the open private space must close now, from the sync remotes as they
 * are, or null. Run whenever sync changes: a private drive that gained a sync
 * remote it must not have, or a retired device-only drive that started
 * syncing with the organization's host.
 */
export function privateSpaceProblem({
  view,
  organizationDriveId,
  remotes,
  known,
}: {
  view: Extract<PrivateWorkspaceView, { kind: "ready" }>;
  organizationDriveId: string;
  remotes: readonly RemoteRegistration[] | null;
  known: KnownOrganizationHosts;
}): string | null {
  const drives = privateDrives(
    view.record,
    view.privateDriveIds.filter(
      (driveId) => driveId !== view.record.personal?.driveId,
    ),
  );
  for (const { driveId, location } of drives) {
    const problem = draftWriteProblem({
      driveId,
      location,
      record: view.record,
      organizationDriveId,
      remotes,
      known,
    });
    if (problem) return problem;
  }
  if (remotes === null) return NO_LOCAL_REACTOR_REASON;
  const organizationOrigins = organizationOriginsOf({
    remotes,
    organizationDriveId,
    known,
  });
  const retiredHosts = new Set<string>();
  for (const remote of remotes) {
    if (!view.retiredDriveIds.includes(remote.driveId) || !remote.url) continue;
    const origin = comparableOrigin(remote.url);
    if (origin && organizationOrigins.includes(origin))
      retiredHosts.add(origin);
  }
  return retiredHosts.size > 0
    ? retiredDriveSyncingWithOrganizationReason([...retiredHosts])
    : null;
}

/** A refusal when a listed private document also sits in another drive. */
async function privateDocumentsInOtherDrives(
  port: PrivateStoragePort,
  drafts: readonly PrivateDraft[],
  profiles: readonly PrivateProfile[],
): Promise<Refused | null> {
  for (const draft of drafts) {
    const elsewhere = (await port.listParents(draft.document.header.id)).filter(
      (parent) => parent !== draft.driveId,
    );
    if (elsewhere.length > 0) {
      const name = draft.document.header.name || draft.document.header.id;
      return {
        kind: "refused",
        reason: documentInAnotherDriveReason(
          `Your private draft "${name}"`,
          elsewhere,
        ),
        recovery: "connect",
      };
    }
  }
  for (const profile of profiles) {
    const elsewhere = (await port.listParents(profile.documentId)).filter(
      (parent) => parent !== profile.driveId,
    );
    if (elsewhere.length > 0) {
      return {
        kind: "refused",
        reason: documentInAnotherDriveReason("Your private profile", elsewhere),
        recovery: "connect",
      };
    }
  }
  return null;
}

/** The newest saved profile in the private drives; a personal drive wins a tie. */
function selectProfile(
  profiles: readonly PrivateProfile[],
): PrivateProfile | null {
  let best: PrivateProfile | null = null;
  for (const profile of profiles) {
    if (best === null) {
      best = profile;
      continue;
    }
    const a = profile.state.updatedAt ?? "";
    const b = best.state.updatedAt ?? "";
    if (
      a > b ||
      (a === b &&
        profile.location === "personal" &&
        best.location !== "personal")
    ) {
      best = profile;
    }
  }
  return best;
}

export type PersonalSync = "none" | "on" | "stopped";

function privateDrives(
  record: WorkspaceRecord,
  deviceDriveIds: readonly string[],
): { driveId: string; location: DraftLocation }[] {
  const drives: { driveId: string; location: DraftLocation }[] =
    deviceDriveIds.map((driveId) => ({ driveId, location: "device" }));
  if (record.personal)
    drives.push({ driveId: record.personal.driveId, location: "personal" });
  return drives;
}

async function profilesInDrives(
  port: PrivateStoragePort,
  drives: readonly { driveId: string; location: DraftLocation }[],
): Promise<PrivateProfile[]> {
  const listed = await Promise.all(
    drives.map(async ({ driveId, location }) => {
      if (!(await port.driveExists(driveId))) return [];
      const entries = await port.listProfiles(driveId);
      return entries.map((entry): PrivateProfile => ({
        documentId: entry.documentId,
        driveId,
        location,
        state: entry.state,
      }));
    }),
  );
  return listed.flat();
}

async function createPrivateDraft(
  input: LoadPrivateWorkspaceInput & { account: AccountKey },
): Promise<string> {
  // Re-check everything: settings or sync may have changed since loading.
  const loaded = await readRecord(input.registry, input.account);
  if (loaded.kind === "refused") {
    throw new PrivateSpaceRefusal(loaded.reason, loaded.recovery);
  }
  const record = loaded.record;
  const assessed = assessRecord({
    record,
    deviceDriveIds: loaded.deviceDriveIds,
    organizationDriveId: input.organizationDriveId,
    remotes: input.port.listRemotes(),
    known: input.registry.organizationHosts(),
  });
  if (assessed.kind === "refused") {
    throw new PrivateSpaceRefusal(assessed.reason, assessed.recovery);
  }

  const driveId = await destinationDrive({
    account: input.account,
    record,
    personalSync: assessed.personalSync,
    registry: input.registry,
    port: input.port,
  });
  if (driveId === input.organizationDriveId) {
    throw new Error(
      "Billing will not create a private draft in the organization drive.",
    );
  }
  // The sync remotes as they are now, after every await above: a remote added
  // while the destination was being prepared stops the draft here.
  const problem = draftWriteProblem({
    driveId,
    location: record.destination,
    record,
    organizationDriveId: input.organizationDriveId,
    remotes: input.port.listRemotes(),
    known: input.registry.organizationHosts(),
  });
  if (problem) throw new Error(problem);
  const profile = selectProfile(
    await profilesInDrives(
      input.port,
      privateDrives(record, loaded.deviceDriveIds),
    ),
  );
  const issuer = profileToInvoiceIssuer(profile?.state ?? null) ?? undefined;
  const currency = profile?.state.currency ?? undefined;
  return input.port.createInvoice({
    driveId,
    name: "New invoice",
    ...(issuer ? { issuer } : {}),
    ...(currency ? { currency } : {}),
  });
}

/**
 * Saves the contributor's private profile. Updates the existing profile
 * document when one is in a private drive; otherwise creates one in the
 * destination drive for new drafts (device or personal Switchboard).
 * Checks the same sync-remote guards as a draft write right before writing.
 */
export async function savePrivateProfile(input: {
  account: AccountKey;
  registry: WorkspaceRegistry;
  port: PrivateStoragePort;
  organizationDriveId: string;
  values: ContributorProfileValues;
  now?: string;
}): Promise<void> {
  const checked = validateContributorProfile(input.values);
  if (!checked.ok) {
    throw new Error(
      `INVALID_INPUT [${checked.issue.field}]: ${checked.issue.message}`,
    );
  }
  const loaded = await readRecord(input.registry, input.account);
  if (loaded.kind === "refused") {
    throw new PrivateSpaceRefusal(loaded.reason, loaded.recovery);
  }
  const record = loaded.record;
  const assessed = assessRecord({
    record,
    deviceDriveIds: loaded.deviceDriveIds,
    organizationDriveId: input.organizationDriveId,
    remotes: input.port.listRemotes(),
    known: input.registry.organizationHosts(),
  });
  if (assessed.kind === "refused") {
    throw new PrivateSpaceRefusal(assessed.reason, assessed.recovery);
  }
  const drives = privateDrives(record, loaded.deviceDriveIds);
  const profiles = await profilesInDrives(input.port, drives);
  const existing = selectProfile(profiles);
  const at = input.now ?? new Date().toISOString();
  const actions = [
    ContributorProfile.actions.saveProfile({ ...checked.value, at }),
  ];
  if (existing) {
    const problem = draftWriteProblem({
      driveId: existing.driveId,
      location: existing.location,
      record,
      organizationDriveId: input.organizationDriveId,
      remotes: input.port.listRemotes(),
      known: input.registry.organizationHosts(),
    });
    if (problem) throw new Error(problem);
    await input.port.executeProfile(existing.documentId, actions);
    return;
  }
  const driveId = await destinationDrive({
    account: input.account,
    record,
    personalSync: assessed.personalSync,
    registry: input.registry,
    port: input.port,
  });
  if (driveId === input.organizationDriveId) {
    throw new Error(
      "Billing will not create a private profile in the organization drive.",
    );
  }
  let problem = draftWriteProblem({
    driveId,
    location: record.destination,
    record,
    organizationDriveId: input.organizationDriveId,
    remotes: input.port.listRemotes(),
    known: input.registry.organizationHosts(),
  });
  if (problem) throw new Error(problem);
  const documentId = await input.port.createProfile(driveId);
  problem = draftWriteProblem({
    driveId,
    location: record.destination,
    record,
    organizationDriveId: input.organizationDriveId,
    remotes: input.port.listRemotes(),
    known: input.registry.organizationHosts(),
  });
  if (problem) throw new Error(problem);
  await input.port.executeProfile(documentId, actions);
}

async function destinationDrive(input: {
  account: AccountKey;
  record: WorkspaceRecord;
  personalSync: PersonalSync;
  registry: WorkspaceRegistry;
  port: PrivateStoragePort;
}): Promise<string> {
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
    case "device":
      // The device-only drive holds the device index; both are made on first use.
      return input.registry.ensureDeviceDrive(input.account);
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

/** The URL's comparable origin when it is an https URL, else null. */
function httpsOriginOf(url: string): string | null {
  try {
    return new URL(url).protocol === "https:" ? comparableOrigin(url) : null;
  } catch {
    return null;
  }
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
  const loaded = await readRecord(input.registry, input.account);
  if (loaded.kind === "refused") throw new Error(loaded.reason);
  const known = input.registry.organizationHosts();
  if (known.driveIds.includes(verified.driveId)) {
    throw new Error("An organization drive cannot be your personal drive.");
  }
  if (input.registry.isDeviceDrive(verified.driveId)) {
    throw new Error("That drive is your device-only drafts drive.");
  }
  // Nothing may yield between checking the live channels and adding sync.
  const remotes = input.port.listRemotes();
  if (remotes === null) {
    throw new Error(
      "This Connect has no local reactor to sync a personal drive with.",
    );
  }
  const organizationOrigins = organizationOriginsOf({
    remotes,
    organizationDriveId: input.organizationDriveId,
    known,
  });
  const endpoint = httpsOriginOf(verified.graphqlEndpoint);
  if (endpoint === null || endpoint !== comparableOrigin(verified.origin)) {
    throw new Error(
      `${verified.origin} asked Billing to sync somewhere else. Billing only syncs with the host you confirmed, over https.`,
    );
  }
  if (organizationOrigins.includes(endpoint)) {
    throw new Error(
      `${verified.origin} serves your organization's billing drive, so it cannot hold private drafts.`,
    );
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
  await input.registry.connect(input.account, {
    driveId: verified.driveId,
    name: verified.name,
    url: verified.url,
    origin: verified.origin,
    graphqlEndpoint: verified.graphqlEndpoint,
    confirmedAt: input.now.toISOString(),
  });
}

/**
 * Stops syncing the personal drive on this device. Removes only the sync
 * channel Billing set up for it (its verified endpoint), never another drive's
 * or another channel, and writes only to this device's own index. Nothing is
 * deleted: the drive and its drafts stay on the host and in this device's
 * replica, and new drafts go to the device again.
 */
export async function disconnectPersonalDrive(input: {
  account: AccountKey;
  registry: WorkspaceRegistry;
  port: PrivateStoragePort;
  organizationDriveId: string;
}): Promise<void> {
  const read = await input.registry.read(input.account);
  if (read.kind === "refused") throw new Error(read.reason);
  const personal = read.kind === "ok" ? read.record.personal : null;
  if (!personal || read.kind !== "ok") {
    throw new Error("No personal Switchboard is connected on this device.");
  }
  if (
    personal.driveId !== input.organizationDriveId &&
    !input.registry.organizationHosts().driveIds.includes(personal.driveId) &&
    !input.registry.isDeviceDrive(personal.driveId)
  ) {
    await input.port.removeRemote({
      driveId: personal.driveId,
      graphqlEndpoint: personal.graphqlEndpoint,
    });
  }
  await input.registry.disconnect(input.account);
}

/**
 * Settings > Reset. Retires this device's index whenever it runs, whether
 * the index can be read or not: the next draft starts a new device-only
 * drafts drive, and the retired drive stays watched for a sync with the
 * organization's host. It also drops this browser's old private-space
 * entries, if any are left. It refuses, changing nothing, when the refusal comes from the
 * environment (no local reactor, no browser storage) or from a sync only
 * Connect can remove. Sync remotes and drafts are left as they are.
 */
export async function resetPrivateSpace(input: {
  account: AccountKey;
  registry: WorkspaceRegistry;
  /**
   * The refusal the contributor saw, if any. Reset changes nothing unless it
   * said Reset helps: a refusal the registry cannot see again (the old
   * browser entries name a drive that syncs) is still honoured.
   */
  refusal?: { reason: string; recovery: RefusalRecovery } | null;
  /** This browser's old entries for the account on this app drive, dropped on Reset. */
  legacy?: {
    storage: LegacyStorage;
    organizationDriveId: string;
    address: string;
  } | null;
}): Promise<void> {
  const refusal = input.refusal;
  if (
    refusal &&
    refusal.recovery !== "reset" &&
    refusal.recovery !== "settings"
  ) {
    throw new Error(refusal.reason);
  }
  const read = await input.registry.read(input.account);
  if (read.kind === "refused" && read.recovery !== "reset") {
    throw new Error(read.reason);
  }
  // Reset always retires the device anchors (ADR 0005, ADR 0012), so the next
  // draft starts a fresh device-only space. Sync remotes and drafts stay.
  input.registry.retire(input.account);
  if (input.legacy) {
    dropLegacyStorage({ ...input.legacy, account: input.account });
  }
}

/** Chooses where new drafts go. Existing drafts stay where they are. */
export async function setDraftDestination(input: {
  account: AccountKey;
  registry: WorkspaceRegistry;
  destination: DraftLocation;
}): Promise<void> {
  const loaded = await readRecord(input.registry, input.account);
  if (loaded.kind === "refused") throw new Error(loaded.reason);
  if (input.destination === "personal" && !loaded.record.personal) {
    throw new Error(
      "Connect a personal Switchboard before sending new drafts there.",
    );
  }
  await input.registry.choose(input.account, input.destination);
}
