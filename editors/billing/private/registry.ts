/**
 * Where each account's private space settings, links and document list live:
 * the device index, one loose Billing Private Index document on this device
 * (ADR 0001, ADR 0021). It belongs to no drive and nothing links to it.
 *
 * Trust: the device index is an index this device created. Its id is kept in
 * this browser's storage right after it is initialized (`device-anchor.ts`,
 * ADR 0012), and only anchored indexes are ever read. An index that arrived
 * by sync is never read, whatever its fields say; a document's own fields
 * never decide trust. Reset retires the anchors: never read again, but any
 * old drive of theirs stays watched for a sync with the organization's host.
 *
 * The index names the private drafts and profiles on this device
 * (`draftIds`, `profileIds`), and each created loose draft or profile is also
 * independently bound to its creating account in browser storage. Billing reads
 * only ids both named by the index and owned by the account.
 *
 * Old device-only drives from before ADR 0021 are never migrated, detached,
 * adopted or deleted by Billing: opening Billing on one refuses cleanly, and
 * an account still anchored to one is told to Reset in Settings (leaving the
 * old drive and its drafts untouched in Connect).
 *
 * Links stay in the device index too, also for drafts in the personal drive:
 * nothing about submissions goes to the personal Switchboard, and that host
 * needs no Billing model installed.
 *
 * Every write goes through the verified on-device client (the port) and is
 * preceded by an authoritative check that the index is still loose
 * (`isolationProblem`), so the index never reaches the app drive or any host.
 * It holds no tokens and no invoice content.
 */
import { generateId } from "document-model";
import type { DeviceAnchors, OwnedDocumentKind } from "./device-anchor.js";
import { isolationProblem, OLD_DEVICE_DRIVE } from "./isolation.js";
import {
  comparableOrigin,
  NO_KNOWN_ORGANIZATION_HOSTS,
  organizationOriginsOf,
} from "./personal-endpoint.js";
import type {
  KnownOrganizationHosts,
  RemoteRegistration,
} from "./personal-endpoint.js";
import { BillingPrivateIndex } from "./private-index-model.js";
import type {
  PrivateIndexAction,
  PrivateIndexEntry,
} from "./private-index-model.js";
import type { DraftLocation, PrivateStoragePort } from "./workspace.js";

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

export interface PersonalDriveRecord {
  driveId: string;
  name: string;
  url: string;
  origin: string;
  graphqlEndpoint: string;
  confirmedAt: string;
}

interface RecordBase {
  version: 1;
}

/** New drafts go to the device unless a confirmed personal drive exists. */
export type WorkspaceRecord =
  | (RecordBase & {
      destination: "device";
      personal: PersonalDriveRecord | null;
    })
  | (RecordBase & { destination: "personal"; personal: PersonalDriveRecord });

/** A private draft's latest submission to one app drive. */
export interface PrivateDraftLink {
  organizationDriveId: string;
  draftId: string;
  submissionId: string;
  submissionKey: string;
  submittedAt: string;
  revision: number;
}

/**
 * What can end a refusal of the private space:
 * - `none`: nothing in Billing. The environment must change (Connect gets a
 *   local reactor, the browser keeps site storage) or Billing reloads.
 * - `reset`: Settings > Reset retires this device's index; the next draft
 *   starts a new private index.
 * - `settings`: the personal-drive settings are wrong; Disconnect or Reset.
 * - `connect`: a private drive syncs with the organization's host, or with a
 *   host Billing cannot identify, or a private document was added to a drive.
 *   Only a change in Connect (removing that sync or that link) ends it, and
 *   Billing reopens by itself once it is gone. Reset is not offered: it would
 *   turn the only warning off while the document can still sync.
 */
export type RefusalRecovery = "none" | "reset" | "settings" | "connect";

/** The private space is closed, with what can end it. */
export class PrivateSpaceRefusal extends Error {
  readonly recovery: RefusalRecovery;
  constructor(reason: string, recovery: RefusalRecovery) {
    super(reason);
    this.name = "PrivateSpaceRefusal";
    this.recovery = recovery;
  }
}

/** Old drives of this device's anchors that Billing watches but never reads. */
interface WatchedDrives {
  /** Old drives of indexes Reset retired: watched for the organization's host. */
  retiredDriveIds: string[];
}

export type RegistryRead =
  | ({ kind: "empty" } & WatchedDrives)
  | ({
      kind: "ok";
      record: WorkspaceRecord;
      links: PrivateDraftLink[];
      /** The device-only drafts the device indexes name (ADR 0021). */
      draftIds: string[];
      /** The loose profile documents the device indexes name. */
      profileIds: string[];
      /**
       * The device indexes: usually one, two when tabs raced on first use.
       * Drafts are listed from all.
       */
      indexDocumentIds: string[];
      /** When the settings last changed; null when they never did. */
      settingsUpdatedAt: string | null;
    } & WatchedDrives)
  | { kind: "refused"; reason: string; recovery: RefusalRecovery };

export interface WorkspaceRegistry {
  /** Whether browser storage is available to hold this device's trust anchors. */
  hasAnchorStorage(): boolean;
  /** This device's settings for the account, its links and its documents, from the device index. */
  read(account: AccountKey): Promise<RegistryRead>;
  /** The device index's id, creating the loose index on first use. */
  ensureIndex(account: AccountKey): Promise<string>;
  /** Binds and names a new device-only draft in the device index, before it is stored. */
  recordDraft(account: AccountKey, draftId: string): Promise<void>;
  /** Binds and names a new loose profile in the device index, before it is stored. */
  recordProfile(account: AccountKey, profileId: string): Promise<void>;
  /** True only when `documentId` is bound to `account` (and to no other account). */
  isOwnedDocument(
    account: AccountKey,
    documentId: string,
    kind: OwnedDocumentKind,
  ): boolean;
  /**
   * Takes a deleted draft out of the private space: out of every device index
   * of the account (its id and its links), then drops its ownership binding.
   * The binding goes last, so a failure half-way never leaves a listed id
   * that no account owns. Safe to run again; it never creates an index.
   */
  forgetDraft(account: AccountKey, draftId: string): Promise<void>;
  connect(account: AccountKey, personal: PersonalDriveRecord): Promise<void>;
  /** Forgets the personal drive on this device; new drafts go to the device. */
  disconnect(account: AccountKey): Promise<void>;
  choose(account: AccountKey, destination: DraftLocation): Promise<void>;
  /**
   * Writes settings moved from old browser storage in one batch. Rejects with
   * `PrivateIndexRefusedError` when the model refuses them.
   */
  restoreSettings(
    account: AccountKey,
    personal: PersonalDriveRecord,
    destination: DraftLocation,
  ): Promise<void>;
  /** Links drafts to submissions in the device index. */
  recordSubmissions(
    account: AccountKey,
    links: readonly PrivateDraftLink[],
  ): Promise<void>;
  /**
   * Retires this device's indexes of the account (Settings > Reset), without
   * reading them: the next draft starts a new private index. Nothing is
   * deleted, and old drives of retired indexes stay watched for a sync with
   * the organization's host.
   */
  retire(account: AccountKey): void;
  /**
   * Every organization drive and host this device opened Billing from, read
   * from browser storage on each call (ADR 0012). Empty without storage, where
   * the private space stays closed anyway.
   */
  organizationHosts(): KnownOrganizationHosts;
  isDeviceDrive(driveId: string): boolean;
  /** Confirmed personal drives of any account on this device (no owner details). */
  isPersonalDrive(driveId: string): boolean;
  /** Records a confirmed personal drive id device-wide, kept through Reset. */
  rememberPersonalDrive(driveId: string): void;
  /** Repairs a personal drive previously misclassified as an organization drive. */
  repairPersonalDrive(input: {
    driveId: string;
    origin?: string | null;
    activeOrganizationOrigins?: readonly string[];
  }): void;
  /**
   * Remembers the app drive Billing is open on as an organization drive, with
   * the hosts it syncs with now. Call it only once the drive is known not to
   * be a device or personal private drive.
   */
  rememberOrganizationDrive(): void;
}

export type IndexPort = Pick<
  PrivateStoragePort,
  | "listRemotes"
  | "listParents"
  | "hasUnexpectedParent"
  | "hasSyncStatus"
  | "readPrivateIndex"
  | "createPrivateIndex"
  | "executePrivateIndex"
>;

/** Runs `run` alone among callers of the same name. */
export type Lock = <T>(name: string, run: () => Promise<T>) => Promise<T>;

const tabQueues = new Map<string, Promise<unknown>>();

/** One caller at a time per name, within this tab. */
export const tabLock: Lock = (name, run) => {
  const previous = tabQueues.get(name) ?? Promise.resolve();
  const next = previous.then(run, run);
  const settled = next.catch(() => undefined);
  tabQueues.set(name, settled);
  void settled.then(() => {
    if (tabQueues.get(name) === settled) tabQueues.delete(name);
  });
  return next;
};

/** One caller at a time per name across this browser's tabs, where it can. */
export function browserLock(): Lock {
  const locks =
    typeof navigator === "undefined"
      ? undefined
      : (navigator as { locks?: LockManager }).locks;
  if (!locks) return tabLock;
  return (name, run) => locks.request(name, run);
}

const UNKNOWN_HOST = "a host Billing cannot identify";

export const DEVICE_DRIVE_SYNCING_REASON = `${OLD_DEVICE_DRIVE} is now connected to a place that Billing did not set up. Billing stopped saving to it to keep the drafts private. Remove that connection in Connect's drive settings, or reset this device's private space in Settings to start a new one.`;

export const LEGACY_DRIVE_NOT_MIGRATED_REASON = `${OLD_DEVICE_DRIVE} is no longer migrated by Billing. Reset this device's private space in Settings to start a new private space on this device; that old drive and its drafts stay in Connect.`;

/** The hosts in quotation marks: an address is a name here, not our words. */
const named = (origins: readonly string[]): string =>
  origins
    .map((origin) => (origin === UNKNOWN_HOST ? origin : `"${origin}"`))
    .join(", ");

/** Where an old device drive syncs with the organization's host, or with a host Billing cannot identify. */
export function deviceDriveSyncingWithOrganizationReason(
  origins: readonly string[],
): string {
  return `${OLD_DEVICE_DRIVE} is now connected to your organization's host (${named(origins)}). Billing stopped saving to it; drafts already in that drive may have reached that host. Remove that connection in Connect's drive settings; Billing checks again when it is gone.`;
}

export function retiredDriveSyncingWithOrganizationReason(
  origins: readonly string[],
): string {
  return `A "Billing · private drafts (this device)" drive you reset earlier is now connected to your organization's host (${named(origins)}). Its drafts may have reached that host. Remove that connection in Connect's drive settings; Billing checks again when it is gone.`;
}

export const DEVICE_INDEX_MISSING_REASON =
  "This device's private-draft settings are missing. Reset this device's private space in Settings to start a new one; no draft is deleted.";

export const NO_LOCAL_REACTOR_REASON =
  "This Connect cannot keep a draft on this device, so it would be stored somewhere else. Private drafts are not available here.";

export const NO_BROWSER_STORAGE_REASON =
  "This browser keeps nothing for this site, so Billing cannot tell your own private-draft settings from ones that came from elsewhere. Allow this site to store data to use private drafts.";

export interface SyncProblem {
  reason: string;
  recovery: RefusalRecovery;
}

/**
 * Why old device drives with these sync remotes cannot be used, or null when
 * none of them syncs. A remote on the organization's host, or on a host whose
 * URL Billing cannot read, can only be ended in Connect (`connect`); any other
 * remote can also be left behind with Reset.
 */
export function deviceDriveSyncProblem({
  driveIds,
  remotes,
  organizationOrigins,
}: {
  driveIds: readonly string[];
  remotes: readonly RemoteRegistration[];
  organizationOrigins: readonly string[];
}): SyncProblem | null {
  const syncing = remotes.filter((remote) => driveIds.includes(remote.driveId));
  if (syncing.length === 0) return null;
  const hosts = organizationHostsOf(syncing, organizationOrigins);
  return hosts.length > 0
    ? {
        reason: deviceDriveSyncingWithOrganizationReason(hosts),
        recovery: "connect",
      }
    : { reason: DEVICE_DRIVE_SYNCING_REASON, recovery: "reset" };
}

/** The organization's hosts (or "unknown") among these remotes. */
function organizationHostsOf(
  remotes: readonly RemoteRegistration[],
  organizationOrigins: readonly string[],
): string[] {
  const hosts = new Set<string>();
  for (const remote of remotes) {
    const origin = remote.url ? comparableOrigin(remote.url) : null;
    if (origin === null) hosts.add(UNKNOWN_HOST);
    else if (organizationOrigins.includes(origin)) hosts.add(origin);
  }
  return [...hosts];
}

export function recordOf(entry: PrivateIndexEntry): WorkspaceRecord {
  const { personalDrive, destination } = entry.state;
  if (destination === "PERSONAL" && personalDrive) {
    return { version: 1, destination: "personal", personal: personalDrive };
  }
  return { version: 1, destination: "device", personal: personalDrive ?? null };
}

function linksOf(entries: readonly PrivateIndexEntry[]): PrivateDraftLink[] {
  const latest = new Map<string, PrivateDraftLink>();
  for (const entry of entries) {
    for (const link of entry.state.links) {
      const key = `${link.organizationDriveId}\n${link.draftId}`;
      const known = latest.get(key);
      if (known && known.revision >= link.revision) continue;
      latest.set(key, {
        organizationDriveId: link.organizationDriveId,
        draftId: link.draftId,
        submissionId: link.submissionId,
        submissionKey: link.submissionKey,
        submittedAt: link.submittedAt,
        revision: link.revision,
      });
    }
  }
  return [...latest.values()];
}

type Snapshot =
  | { kind: "refused"; reason: string; recovery: RefusalRecovery }
  | ({ kind: "ready"; device: PrivateIndexEntry[] } & WatchedDrives);

const { actions } = BillingPrivateIndex;

const SETTINGS = "This device's private-draft settings";

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

export function createIndexRegistry({
  port,
  anchors,
  organizationDriveId,
  lock = tabLock,
  now = () => new Date().toISOString(),
  newId = generateId,
}: {
  port: IndexPort;
  /** The indexes this device created; null where the browser keeps none. */
  anchors: DeviceAnchors | null;
  /** The app drive Billing is open on: never a target. */
  organizationDriveId: string;
  lock?: Lock;
  now?: () => string;
  newId?: () => string;
}): WorkspaceRegistry {
  const refused = (reason: string, recovery: RefusalRecovery): Snapshot => ({
    kind: "refused",
    reason,
    recovery,
  });

  const organizationHosts = (): KnownOrganizationHosts =>
    anchors?.organizationHosts() ?? NO_KNOWN_ORGANIZATION_HOSTS;

  const organizationOrigins = (remotes: readonly RemoteRegistration[]) =>
    organizationOriginsOf({
      remotes,
      organizationDriveId,
      known: organizationHosts(),
    });

  const lockName = (account: AccountKey) => `billing-device-index:${account}`;

  /** This device's indexes of the account, oldest first, or why not. */
  async function snapshot(account: AccountKey): Promise<Snapshot> {
    const initialRemotes = port.listRemotes();
    if (initialRemotes === null) {
      return refused(NO_LOCAL_REACTOR_REASON, "none");
    }
    if (anchors === null) return refused(NO_BROWSER_STORAGE_REASON, "none");
    const device: PrivateIndexEntry[] = [];
    for (const anchor of anchors.list(account)) {
      if (anchors.hasConflictingIndex(account, anchor.documentId)) {
        return refused(DEVICE_INDEX_MISSING_REASON, "reset");
      }
      if (anchor.driveId !== null) {
        if (anchor.driveId === organizationDriveId) {
          return refused(DEVICE_INDEX_MISSING_REASON, "reset");
        }
        const syncing = deviceDriveSyncProblem({
          driveIds: [anchor.driveId],
          remotes: initialRemotes,
          organizationOrigins: organizationOrigins(initialRemotes),
        });
        if (syncing) return refused(syncing.reason, syncing.recovery);
        return refused(LEGACY_DRIVE_NOT_MIGRATED_REASON, "reset");
      }
      const entry = await port.readPrivateIndex(anchor.documentId);
      if (!entry) continue;
      if (entry.state.account !== account) {
        return refused(DEVICE_INDEX_MISSING_REASON, "reset");
      }
      const parents = await isolationProblem(port, {
        documentId: entry.documentId,
        what: SETTINGS,
      });
      if (parents) return refused(parents.reason, parents.recovery);
      device.push(entry);
    }
    const retiredDriveIds = unique(
      anchors
        .listRetired(account)
        .flatMap((anchor) => (anchor.driveId !== null ? [anchor.driveId] : [])),
    );

    // The sync remotes as they are now, after every read above.
    const remotes = port.listRemotes();
    if (remotes === null) return refused(NO_LOCAL_REACTOR_REASON, "none");
    const retiredHosts = organizationHostsOf(
      remotes.filter((remote) => retiredDriveIds.includes(remote.driveId)),
      organizationOrigins(remotes),
    ).filter((host) => host !== UNKNOWN_HOST);
    if (retiredHosts.length > 0) {
      return refused(
        retiredDriveSyncingWithOrganizationReason(retiredHosts),
        "connect",
      );
    }
    return {
      kind: "ready",
      device,
      retiredDriveIds,
    };
  }

  async function ready(account: AccountKey): Promise<PrivateIndexEntry[]> {
    const snap = await snapshot(account);
    if (snap.kind === "refused") {
      throw new PrivateSpaceRefusal(snap.reason, snap.recovery);
    }
    return snap.device;
  }

  /**
   * Checks right before the write that the index is still loose and that this
   * is the local reactor, then writes.
   */
  async function write(
    documentId: string,
    list: PrivateIndexAction[],
  ): Promise<void> {
    if (port.listRemotes() === null) {
      throw new PrivateSpaceRefusal(NO_LOCAL_REACTOR_REASON, "none");
    }
    const problem = await isolationProblem(port, {
      documentId,
      what: SETTINGS,
      allowedParent: null,
    });
    if (problem) {
      throw new PrivateSpaceRefusal(problem.reason, problem.recovery);
    }
    if (port.listRemotes() === null) {
      throw new PrivateSpaceRefusal(NO_LOCAL_REACTOR_REASON, "none");
    }
    await port.executePrivateIndex(documentId, list);
  }

  function ensureIndex(account: AccountKey): Promise<string> {
    // Two tabs, or create and connect at once, would each make an index.
    return lock(lockName(account), async () => {
      const existing = (await ready(account)).at(0);
      if (existing) return existing.documentId;
      // A loose document: no drive, no parent (ADR 0021).
      const documentId = await port.createPrivateIndex();
      await write(documentId, [
        actions.initializeIndex({ account, at: now() }),
      ]);
      // Anchored as soon as it is initialized, and before any other write: an
      // index that failed to set up is never read, and a later refused write
      // cannot make the next load create another index.
      anchors?.add(account, { documentId, driveId: null });
      return documentId;
    });
  }

  async function updateDevice(
    account: AccountKey,
    list: PrivateIndexAction[],
  ): Promise<void> {
    await ensureIndex(account);
    const device = (await ready(account)).at(0);
    if (!device) throw new Error("Your private workspace is not open.");
    await write(device.documentId, list);
  }

  return {
    hasAnchorStorage: () => anchors !== null,

    async read(account) {
      const snap = await snapshot(account);
      if (snap.kind === "refused") return snap;
      const watched = {
        retiredDriveIds: snap.retiredDriveIds,
      };
      const primary = snap.device.at(0);
      if (!primary) return { kind: "empty", ...watched };
      return {
        kind: "ok",
        record: recordOf(primary),
        links: linksOf(snap.device),
        draftIds: unique(
          snap.device.flatMap((entry) => entry.state.draftIds ?? []),
        ),
        profileIds: unique(
          snap.device.flatMap((entry) => entry.state.profileIds ?? []),
        ),
        indexDocumentIds: snap.device.map((entry) => entry.documentId),
        settingsUpdatedAt: primary.state.settingsUpdatedAt ?? null,
        ...watched,
      };
    },

    ensureIndex,

    async recordDraft(account, draftId) {
      if (anchors === null) {
        throw new PrivateSpaceRefusal(NO_BROWSER_STORAGE_REASON, "none");
      }
      anchors.bindDocument(account, draftId, "draft");
      await updateDevice(account, [
        actions.recordDraft({ draftId, at: now() }),
      ]);
    },

    async recordProfile(account, profileId) {
      if (anchors === null) {
        throw new PrivateSpaceRefusal(NO_BROWSER_STORAGE_REASON, "none");
      }
      anchors.bindDocument(account, profileId, "profile");
      await updateDevice(account, [
        actions.recordProfile({ profileId, at: now() }),
      ]);
    },

    isOwnedDocument: (account, documentId, kind) =>
      anchors?.isOwnedDocument(account, documentId, kind) ?? false,

    async forgetDraft(account, draftId) {
      if (anchors === null) {
        throw new PrivateSpaceRefusal(NO_BROWSER_STORAGE_REASON, "none");
      }
      // Every index that names it: two tabs may once have made two indexes.
      for (const entry of await ready(account)) {
        const listed =
          (entry.state.draftIds ?? []).includes(draftId) ||
          entry.state.links.some((link) => link.draftId === draftId);
        if (!listed) continue;
        await write(entry.documentId, [
          actions.forgetDraft({ draftId, at: now() }),
        ]);
      }
      anchors.unbindDocument(account, draftId, "draft");
    },

    connect: (account, personal) =>
      updateDevice(account, [actions.connectPersonalDrive(personal)]),

    disconnect: (account) =>
      updateDevice(account, [actions.disconnectPersonalDrive({ at: now() })]),

    choose: (account, destination) =>
      updateDevice(account, [
        actions.setDraftDestination({
          destination: destination === "personal" ? "PERSONAL" : "DEVICE",
          at: now(),
        }),
      ]),

    restoreSettings: (account, personal, destination) =>
      updateDevice(account, [
        actions.connectPersonalDrive(personal),
        ...(destination === "personal"
          ? []
          : [
              actions.setDraftDestination({ destination: "DEVICE", at: now() }),
            ]),
      ]),

    async recordSubmissions(account, links) {
      if (links.length === 0) return;
      await updateDevice(
        account,
        links.map((link) =>
          actions.recordSubmission({ ...link, id: newId(), at: now() }),
        ),
      );
    },

    retire(account) {
      anchors?.retire(account);
    },

    organizationHosts,
    isDeviceDrive: (driveId) => anchors?.isDeviceDrive(driveId) ?? true,
    isPersonalDrive: (driveId) => anchors?.isPersonalDrive(driveId) ?? false,
    rememberPersonalDrive(driveId) {
      anchors?.rememberPersonalDrive(driveId);
    },
    repairPersonalDrive({ driveId, origin, activeOrganizationOrigins }) {
      anchors?.repairPersonalDrive({
        driveId,
        origin,
        activeOrganizationDriveId: organizationDriveId,
        activeOrganizationOrigins,
      });
    },

    rememberOrganizationDrive() {
      const remotes = port.listRemotes() ?? [];
      anchors?.rememberOrganizationDrive({
        driveId: organizationDriveId,
        origins: remotes
          .filter((remote) => remote.driveId === organizationDriveId)
          .flatMap((remote) => (remote.url ? [remote.url] : [])),
      });
    },
  };
}
