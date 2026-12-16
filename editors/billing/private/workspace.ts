/**
 * The private workspace's decisions, independent of React and Connect.
 *
 * `loadPrivateWorkspace` answers, for one signed-in account on this device:
 * which private drafts it has (the loose documents its device index names,
 * ADR 0021, and the drafts in a connected personal drive), where a new draft
 * goes, and whether anything about the identity, the local reactor, a sync
 * remote or a document's parents is unexpected. Anything unexpected refuses
 * the workspace instead of guessing. It never writes to the organization
 * drive the app is open on, and it never creates a drive.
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
  FOLD_FAILED_REASON,
  foldedDriveSyncProblem,
  isolationProblem,
} from "./isolation.js";
import {
  accountKeyFor,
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

/** A node of a drive, as `listDriveNodes` reads it. */
export interface DriveNode {
  id: string;
  kind: string;
  documentType: string | null;
}

/** The local reactor, as the private workspace uses it. It never creates a drive. */
export interface PrivateStoragePort {
  /** Sync remotes of the local reactor; null when Connect has no local reactor. */
  listRemotes(): readonly RemoteRegistration[] | null;
  driveExists(driveId: string): Promise<boolean>;
  /**
   * The documents (drives) with a relationship to this document. A document
   * syncs through every drive that lists it, not only the one it was made in.
   */
  listParents(documentId: string): Promise<string[]>;
  addRemote(input: { driveId: string; graphqlEndpoint: string }): Promise<void>;
  /** Removes the drive's sync remotes with exactly this endpoint, and no other. */
  removeRemote(input: {
    driveId: string;
    graphqlEndpoint: string;
  }): Promise<void>;
  /** The invoices in one drive (the personal drive). */
  listInvoices(driveId: string): Promise<InvoiceDocument[]>;
  /** Exactly the invoices among these ids; ids of anything else are skipped. */
  readInvoices(ids: readonly string[]): Promise<InvoiceDocument[]>;
  /**
   * Creates a draft: in the personal drive, or, with `driveId: null`, a loose
   * document in no drive. A loose draft's id goes to `beforeStore` first.
   */
  createInvoice(input: {
    driveId: string | null;
    name: string;
    /** Issuer prefilled from the private profile on a new draft only. */
    issuer?: InvoiceState["issuer"];
    /** Default currency prefilled from the private profile on a new draft only. */
    currency?: string;
    beforeStore?: (id: string) => Promise<void>;
  }): Promise<string>;
  /** The private index with this id, or null when there is none. */
  readPrivateIndex(documentId: string): Promise<PrivateIndexEntry | null>;
  /** Creates an empty private index: a loose document in no drive. */
  createPrivateIndex(): Promise<string>;
  /**
   * Applies actions to a private index. Rejects with `PrivateIndexRefusedError`
   * when the model refuses one, and with another error when the write fails.
   */
  executePrivateIndex(
    documentId: string,
    actions: readonly PrivateIndexAction[],
  ): Promise<void>;
  /** The Contributor Profile documents in one drive (the personal drive). */
  listProfiles(driveId: string): Promise<ContributorProfileEntry[]>;
  /** Exactly the profiles among these ids, as loose documents. */
  readProfiles(ids: readonly string[]): Promise<ContributorProfileEntry[]>;
  /**
   * Creates an empty profile in the personal drive or, with `driveId: null`,
   * a loose one whose id goes to `beforeStore` first.
   */
  createProfile(input: {
    driveId: string | null;
    beforeStore?: (id: string) => Promise<void>;
  }): Promise<string>;
  /**
   * Applies actions to a contributor profile. Rejects with
   * `ContributorProfileRefusedError` when the model refuses one.
   */
  executeProfile(
    documentId: string,
    actions: readonly ContributorProfileAction[],
  ): Promise<void>;
  /** Fold-in of an old device drive (ADR 0021): its nodes. */
  listDriveNodes(driveId: string): Promise<DriveNode[]>;
  /** Fold-in: the documents the drive links to as children. */
  listChildren(driveId: string): Promise<string[]>;
  /** Fold-in: removes the drive's "child" link to the document; the document stays. */
  detachChild(driveId: string, documentId: string): Promise<void>;
  /** Fold-in: deletes the drive with the default propagation, so its documents stay. */
  deleteDrive(driveId: string): Promise<void>;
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
  /** The personal drive holding the draft; null for a device-only (loose) draft. */
  driveId: string | null;
}

export interface PrivateProfile {
  documentId: string;
  /** The personal drive holding the profile; null for a loose one. */
  driveId: string | null;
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
      /** Every profile document of the space, so edits reload the space. */
      profileDocumentIds: string[];
      /** The personal drive drafts are listed from, when one is connected. */
      privateDriveIds: string[];
      /** Old device drives that are gone: any sync remote on one closes the space. */
      foldedDriveIds: string[];
      /** Old drives of indexes Reset retired: watched for a sync with the organization's host. */
      retiredDriveIds: string[];
      /** This device's index documents. */
      indexDocumentIds: string[];
      /**
       * The loose documents of the space (device drafts and profiles, the
       * index): in no drive, so any sync status of one means it started to
       * sync (ADR 0021).
       */
      looseDocumentIds: string[];
      /** Links from this account's drafts to submissions on this app drive. */
      links: PrivateDraftLink[];
      create: () => Promise<string>;
    };

export const MIGRATION_FAILED_REASON =
  "Billing could not move this browser's saved private-draft settings and submission links into your private space. Nothing was lost; reload to try again, or reset this device's private space in Settings to drop them from this browser.";

export async function loadPrivateWorkspace(
  input: LoadPrivateWorkspaceInput,
): Promise<PrivateWorkspaceView> {
  const identity = checkIdentity(input);
  if (identity.kind === "refused") {
    return { ...identity, account: null, recovery: "none" };
  }
  const { account } = identity;
  // Billing opened on an old device drive of any account on this device
  // (ADR 0021 keeps refusing it; it is never remembered as an organization
  // drive and never folded while it is open).
  if (input.registry.isDeviceDrive(input.organizationDriveId)) {
    return {
      kind: "refused",
      reason: PRIVATE_DRIVE_OPEN_REASON,
      account,
      recovery: "none",
    };
  }
  const folded = await foldOldDrives(input.registry, account);
  if (folded) return { ...folded, account };
  if (input.legacy) {
    try {
      const moved = await migrateLegacyStorage({
        storage: input.legacy,
        account,
        address: input.shellAddress.trim().toLowerCase(),
        organizationDriveId: input.organizationDriveId,
        registry: input.registry,
      });
      // The oldest settings may name a drive the new index adopted.
      if (moved === "moved") {
        const adopted = await foldOldDrives(input.registry, account);
        if (adopted) return { ...adopted, account };
      }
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
  const { record, links, indexDocumentIds, retiredDriveIds, foldedDriveIds } =
    loaded;
  // The drive Billing is open on is an organization drive unless it is the
  // account's personal drive: remember it and its hosts on this device
  // before any check, so no personal Switchboard can ever be one of them, with
  // this or any other organization open (M2).
  if (record.personal?.driveId !== input.organizationDriveId) {
    input.registry.rememberOrganizationDrive();
  }
  const assessed = assessRecord({
    record,
    organizationDriveId: input.organizationDriveId,
    remotes: input.port.listRemotes(),
    known: input.registry.organizationHosts(),
  });
  if (assessed.kind === "refused") return { ...assessed, account };

  const listed = await listPrivateDocuments(input.port, loaded);
  if (listed.kind === "refused") return { ...listed, account };
  const { drafts, profiles } = listed;

  return {
    kind: "ready",
    account,
    record,
    drafts,
    profile: selectProfile(profiles),
    profileDocumentIds: profiles.map((entry) => entry.documentId),
    privateDriveIds: record.personal ? [record.personal.driveId] : [],
    foldedDriveIds,
    retiredDriveIds,
    indexDocumentIds,
    looseDocumentIds: [
      ...indexDocumentIds,
      ...drafts
        .filter((draft) => draft.driveId === null)
        .map((draft) => draft.document.header.id),
      ...profiles
        .filter((profile) => profile.driveId === null)
        .map((profile) => profile.documentId),
    ],
    links: links.filter(
      (link) => link.organizationDriveId === input.organizationDriveId,
    ),
    create: () => createPrivateDraft({ ...input, account }),
  };
}

/** Folds old device drives in (ADR 0021); a refusal when a write failed half way. */
async function foldOldDrives(
  registry: WorkspaceRegistry,
  account: AccountKey,
): Promise<Refused | null> {
  try {
    await registry.fold(account);
    return null;
  } catch (error) {
    if (error instanceof PrivateSpaceRefusal) {
      return {
        kind: "refused",
        reason: error.message,
        recovery: error.recovery,
      };
    }
    return { kind: "refused", reason: FOLD_FAILED_REASON, recovery: "none" };
  }
}

/**
 * The private drafts and profiles: exactly the loose documents the device
 * index names, and the documents in the personal drive. Each one is checked
 * to have no parent (a personal one: no parent but that drive).
 */
async function listPrivateDocuments(
  port: PrivateStoragePort,
  loaded: LoadedRecord,
): Promise<
  Refused | { kind: "ok"; drafts: PrivateDraft[]; profiles: PrivateProfile[] }
> {
  const personal = loaded.record.personal;
  const personalListed =
    personal && (await port.driveExists(personal.driveId))
      ? await Promise.all([
          port.listInvoices(personal.driveId),
          port.listProfiles(personal.driveId),
        ])
      : ([[], []] as const);
  const [deviceInvoices, deviceProfiles] = await Promise.all([
    port.readInvoices(loaded.draftIds),
    port.readProfiles(loaded.profileIds),
  ]);
  const drafts: PrivateDraft[] = [
    ...deviceInvoices.map((document): PrivateDraft => ({
      document,
      location: "device",
      driveId: null,
    })),
    ...personalListed[0].map((document): PrivateDraft => ({
      document,
      location: "personal",
      driveId: personal?.driveId ?? null,
    })),
  ];
  const profiles: PrivateProfile[] = [
    ...deviceProfiles.map((entry) => profileOf(entry, "device")),
    ...personalListed[1].map((entry) => profileOf(entry, "personal")),
  ];
  for (const draft of drafts) {
    const name = draft.document.header.name || draft.document.header.id;
    const problem = await isolationProblem(port, {
      documentId: draft.document.header.id,
      what: `Your private draft "${name}"`,
      allowedParent: draft.driveId,
    });
    if (problem) return { kind: "refused", ...problem };
  }
  for (const profile of profiles) {
    const problem = await isolationProblem(port, {
      documentId: profile.documentId,
      what: "Your private profile",
      allowedParent: profile.driveId,
    });
    if (problem) return { kind: "refused", ...problem };
  }
  return { kind: "ok", drafts, profiles };
}

function profileOf(
  entry: ContributorProfileEntry,
  location: DraftLocation,
): PrivateProfile {
  return {
    documentId: entry.documentId,
    driveId: entry.driveId,
    location,
    state: entry.state,
  };
}

const EMPTY_RECORD: WorkspaceRecord = {
  version: 1,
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
  draftIds: string[];
  profileIds: string[];
  indexDocumentIds: string[];
  foldedDriveIds: string[];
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
        draftIds: [],
        profileIds: [],
        indexDocumentIds: [],
        foldedDriveIds: read.foldedDriveIds,
        retiredDriveIds: read.retiredDriveIds,
      };
    case "ok": {
      const personal = read.record.personal;
      if (personal && registry.isDeviceDrive(personal.driveId)) {
        return {
          kind: "refused",
          reason:
            'An old "Billing · private drafts (this device)" drive cannot be your personal drive. Disconnect it in Settings.',
          recovery: "settings",
        };
      }
      return {
        kind: "ok",
        record: read.record,
        links: read.links,
        draftIds: read.draftIds,
        profileIds: read.profileIds,
        indexDocumentIds: read.indexDocumentIds,
        foldedDriveIds: read.foldedDriveIds,
        retiredDriveIds: read.retiredDriveIds,
      };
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
  organizationDriveId,
  remotes,
  known,
}: {
  record: WorkspaceRecord;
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
  if (!record.personal) return { kind: "ok", personalSync: "none" };
  const problem = personalDriveProblem({
    personal: record.personal,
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
  "This drive holds private drafts, not your organization's billing. Open your organization's Billing drive to use Billing.";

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
  organizationOrigins,
}: {
  personal: PersonalDriveRecord;
  organizationOrigins: readonly string[];
}): string | null {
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
 * Why the sync remotes, as they are now, forbid writing a private draft or
 * profile, or null. It reads nothing: pass the remotes as they are right
 * before the write. A device-only (loose) document is in no drive, so only
 * the local reactor matters; the personal drive may sync only with the
 * endpoint the contributor confirmed, on a host that does not serve the
 * organization.
 */
export function draftSyncProblem({
  driveId,
  location,
  record,
  organizationDriveId,
  remotes,
  known,
}: {
  /** The personal drive holding the document; null for a loose one. */
  driveId: string | null;
  location: DraftLocation;
  record: WorkspaceRecord;
  organizationDriveId: string;
  remotes: readonly RemoteRegistration[] | null;
  /** The organization hosts this device remembers, read right before the write. */
  known: KnownOrganizationHosts;
}): string | null {
  if (remotes === null) return NO_LOCAL_REACTOR_REASON;
  if (location === "device") {
    return driveId === null
      ? null
      : "This draft is in a drive, not in your private space on this device. Billing stopped; reopen the draft from the list.";
  }
  if (
    driveId === null ||
    driveId === organizationDriveId ||
    known.driveIds.includes(driveId)
  )
    return PRIVATE_DRIVE_OPEN_REASON;
  const organizationOrigins = organizationOriginsOf({
    remotes,
    organizationDriveId,
    known,
  });
  const personal = record.personal;
  if (personal?.driveId !== driveId) {
    return "This draft's drive is no longer your personal drive. Billing stopped; reopen the draft from the list.";
  }
  const problem = personalDriveProblem({ personal, organizationOrigins });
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
 * Why a private draft or profile may not be written now, or null: the sync
 * remotes as they are (`draftSyncProblem`), then the document's parents read
 * now (`isolationProblem`, ADR 0021). Call it right before every write.
 */
export async function draftWriteProblem(input: {
  port: Pick<PrivateStoragePort, "listParents">;
  documentId: string;
  what: string;
  driveId: string | null;
  location: DraftLocation;
  record: WorkspaceRecord;
  organizationDriveId: string;
  remotes: readonly RemoteRegistration[] | null;
  known: KnownOrganizationHosts;
}): Promise<string | null> {
  const sync = draftSyncProblem(input);
  if (sync !== null) return sync;
  const isolation = await isolationProblem(input.port, {
    documentId: input.documentId,
    what: input.what,
    allowedParent: input.driveId,
  });
  return isolation?.reason ?? null;
}

/**
 * Why the open private space must close now, from the sync remotes as they
 * are, or null. Run whenever sync changes: the personal drive syncing where
 * it must not, a sync remote on an old device drive Billing folded in, or an
 * old retired drive that started syncing with the organization's host.
 * Parents of loose documents are checked before every write and on the
 * reactor's relationship events, not here.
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
  if (remotes === null) return NO_LOCAL_REACTOR_REASON;
  const personal = view.record.personal;
  if (personal) {
    const problem = draftSyncProblem({
      driveId: personal.driveId,
      location: "personal",
      record: view.record,
      organizationDriveId,
      remotes,
      known,
    });
    if (problem) return problem;
  }
  const folded = foldedDriveSyncProblem({
    remotes,
    foldedDriveIds: view.foldedDriveIds,
  });
  if (folded) return folded.reason;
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

/** The newest saved profile; one in the personal drive wins a tie. */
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

/** Every profile of the space, as `listPrivateDocuments` reads them, without the parent checks. */
async function profilesOf(
  port: PrivateStoragePort,
  loaded: LoadedRecord,
): Promise<PrivateProfile[]> {
  const personal = loaded.record.personal;
  const [device, inPersonal] = await Promise.all([
    port.readProfiles(loaded.profileIds),
    personal && (await port.driveExists(personal.driveId))
      ? port.listProfiles(personal.driveId)
      : Promise.resolve([]),
  ]);
  return [
    ...device.map((entry) => profileOf(entry, "device")),
    ...inPersonal.map((entry) => profileOf(entry, "personal")),
  ];
}

function writeProblemFor(
  input: {
    port: PrivateStoragePort;
    registry: WorkspaceRegistry;
    organizationDriveId: string;
  },
  record: WorkspaceRecord,
  target: {
    documentId: string;
    what: string;
    driveId: string | null;
    location: DraftLocation;
  },
): Promise<string | null> {
  return draftWriteProblem({
    ...target,
    port: input.port,
    record,
    organizationDriveId: input.organizationDriveId,
    remotes: input.port.listRemotes(),
    known: input.registry.organizationHosts(),
  });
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
    organizationDriveId: input.organizationDriveId,
    remotes: input.port.listRemotes(),
    known: input.registry.organizationHosts(),
  });
  if (assessed.kind === "refused") {
    throw new PrivateSpaceRefusal(assessed.reason, assessed.recovery);
  }
  const profile = selectProfile(await profilesOf(input.port, loaded));
  const issuer = profileToInvoiceIssuer(profile?.state ?? null) ?? undefined;
  const currency = profile?.state.currency ?? undefined;
  const prefill = {
    name: "New invoice",
    ...(issuer ? { issuer } : {}),
    ...(currency ? { currency } : {}),
  };
  if (record.destination === "personal") {
    const driveId = await personalDestination(input.port, record, assessed);
    // The sync remotes as they are now, after every await above.
    const problem = draftSyncProblem({
      driveId,
      location: "personal",
      record,
      organizationDriveId: input.organizationDriveId,
      remotes: input.port.listRemotes(),
      known: input.registry.organizationHosts(),
    });
    if (problem) throw new Error(problem);
    return input.port.createInvoice({ driveId, ...prefill });
  }
  // A loose draft (ADR 0021): the index names it before it is stored, and
  // the index is checked to be loose right before that write.
  await input.registry.ensureIndex(input.account);
  const draftId = await input.port.createInvoice({
    driveId: null,
    ...prefill,
    beforeStore: (id) => input.registry.recordDraft(input.account, id),
  });
  const problem = await isolationProblem(input.port, {
    documentId: draftId,
    what: "Your new private draft",
  });
  if (problem) throw new PrivateSpaceRefusal(problem.reason, problem.recovery);
  return draftId;
}

/**
 * Saves the contributor's private profile. Updates the existing profile
 * document; otherwise creates one where new drafts go: a loose document on
 * this device (ADR 0021), or the personal Switchboard drive. Runs the same
 * write check as a draft (sync remotes, then parents) right before writing.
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
    organizationDriveId: input.organizationDriveId,
    remotes: input.port.listRemotes(),
    known: input.registry.organizationHosts(),
  });
  if (assessed.kind === "refused") {
    throw new PrivateSpaceRefusal(assessed.reason, assessed.recovery);
  }
  const existing = selectProfile(await profilesOf(input.port, loaded));
  const at = input.now ?? new Date().toISOString();
  const actions = [
    ContributorProfile.actions.saveProfile({ ...checked.value, at }),
  ];
  const checkThenWrite = async (target: {
    documentId: string;
    driveId: string | null;
    location: DraftLocation;
  }) => {
    const problem = await writeProblemFor(input, record, {
      ...target,
      what: "Your private profile",
    });
    if (problem) throw new Error(problem);
    await input.port.executeProfile(target.documentId, actions);
  };
  if (existing) {
    await checkThenWrite(existing);
    return;
  }
  if (record.destination === "personal") {
    const driveId = await personalDestination(input.port, record, assessed);
    const problem = draftSyncProblem({
      driveId,
      location: "personal",
      record,
      organizationDriveId: input.organizationDriveId,
      remotes: input.port.listRemotes(),
      known: input.registry.organizationHosts(),
    });
    if (problem) throw new Error(problem);
    const documentId = await input.port.createProfile({ driveId });
    await checkThenWrite({ documentId, driveId, location: "personal" });
    return;
  }
  // A loose profile (ADR 0021), named by the index before it is stored.
  await input.registry.ensureIndex(input.account);
  const documentId = await input.port.createProfile({
    driveId: null,
    beforeStore: (id) => input.registry.recordProfile(input.account, id),
  });
  await checkThenWrite({ documentId, driveId: null, location: "device" });
}

/** The personal drive as the destination of a new document, or why not. */
async function personalDestination(
  port: PrivateStoragePort,
  record: Extract<WorkspaceRecord, { destination: "personal" }>,
  assessed: { personalSync: PersonalSync },
): Promise<string> {
  if (
    assessed.personalSync !== "on" ||
    !(await port.driveExists(record.personal.driveId))
  ) {
    throw new Error(
      `Your personal Switchboard (${record.personal.origin}) is not syncing on this device. Reconnect it in Settings, or choose This device for new drafts.`,
    );
  }
  return record.personal.driveId;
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
    throw new Error(
      'That drive is an old "Billing · private drafts (this device)" drive of this device.',
    );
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
 * the index can be read or not: the next draft starts a new private index,
 * and the drafts the old one named stay on this device, unlisted, until site
 * data is cleared (ADR 0021). An old drive of a retired index stays watched
 * for a sync with the organization's host. It also drops this browser's old
 * private-space entries, if any are left. It refuses, changing nothing, when
 * the refusal comes from the environment (no local reactor, no browser
 * storage) or from a sync or link only Connect can remove. Sync remotes and
 * drafts are left as they are.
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
  // Reset always retires the device anchors (ADR 0005, ADR 0012, ADR 0021), so
  // the next draft starts a fresh private index. Sync remotes and drafts stay.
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
